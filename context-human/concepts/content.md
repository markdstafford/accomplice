---
created: 2026-12-17
last_updated: 2026-12-17
status: active
roadmap: conversation-reading
---

# Content

**Content** is what a person, app or agent wrote, including text Accomplice generates.
This concept defines what a message means when it moves between tools or readers.
`sources` describes the records that carry it, `conversations` explains which messages belong
together, and `reading` describes how they appear.

## One message, four forms

Priya writes “Ask @Alex in #rollout” in Slack. She selects Alex and the channel from Slack's
suggestions. Later she pastes the same sentence into a code example. Only the first message
identifies an account and a place.

| Form | What it preserves in Priya's example |
| --- | --- |
| Original | Slack's text, formatting and evidence of which account and channel Priya selected. |
| Normalized | The words and those two references in a form shared across tools. The code example stays literal. |
| Resolved | Names and destinations the reader can see. Curtis sees “Ask @Alex Chen in #rollout”. Enzo, who lacks access to the channel, sees “Ask @Alex in #channel”. |
| Assembled | The selected messages in order, each with its author, place and time. A pasted conversation stays inside the message that quoted it. |

Accomplice can resolve one message or an entire conversation for a reader. A personal name
change affects how a reference reads. It leaves Priya's wording and her choice of account intact.

Generated titles, summaries and notes can cite the same accounts and places. The same rules
govern which names and links a reader sees. Readers can tell which words Accomplice supplied.

## What a reference identifies

| In the message | What the reference identifies |
| --- | --- |
| Account mention | The particular account the author selected, even after a change to the accounts grouped under one person |
| Place reference | The same place in the same connection, even after a rename |
| Message, issue or pull request link | The original target, even if Accomplice groups the work into a different conversation |
| Accomplice conversation or participant link | The Accomplice item the reader has permission to see |
| Ordinary link | The author's destination, with the original link text |
| Broadcast such as @here | The audience in that place at the time of the message |

Keep the source wording for broadcasts and named groups when Accomplice lacks more detail.
Reading or quoting a broadcast never notifies anyone. A profile link alone cannot establish
“You were tagged”. That judgment requires evidence of a tag from the source.

### When a name is missing

Priya's message joins its thread as soon as it arrives. Accomplice can identify Alex's account
before Slack supplies a name. In the meantime, readers may see an identifier they have permission
to see, or a fallback such as “@someone” or “#channel”.

If a reader loses access, remove the affected label and link immediately. Never substitute a
different account's profile for a missing destination.

## What survives translation

- Preserve paragraphs, intentional line breaks, emphasis, strikethrough, quotes, ordered and
  unordered lists, nesting, inline code and code blocks. A literal example of markup stays literal.
- Preserve table headings, the association between each value and its column, and reading order.
  Where a table cannot be represented, label the values in each row.
- Preserve each task's checked state and nesting. Readers cannot toggle a task. A checkmark
  emoji remains an emoji. A line drawn through a completed task for the reader never becomes
  part of the author's text.
- Keep standard emoji, including modifiers. A workspace emoji belongs to its originating workspace.
  Two workspaces may use the same shortcode for different artwork. Show the typed shortcode when
  the artwork is missing, inaccessible or unsupported.
- Keep inline images in place. Show a description or filename when the image cannot be shown.
  Keep a useful filename and a permitted link to the source for other files. If only a filename
  was supplied, offer the containing message when possible.
- Keep meaningful text or a destination when a card is the only content. A generated preview of a
  pasted link must not duplicate the message or supply evidence about an inaccessible target.

## Searching and interpreting content

A search for “Alex Chen” finds those words. Selecting Alex Chen from suggestions finds references
to the accounts the reader can see belong to Alex. A message that says “Ask Alex Chen” in plain
text can match the first search without matching the second.

Accomplice uses normalized content to group messages and generate summaries. A personal rename
can change search suggestions and the labels readers see without changing either result.
When identity matters, use the evidence in `participants`. When the subject
of a pull request matters, its visible title may help. A reader's nickname for its author
establishes neither fact.

Missing evidence holds up only the judgment that needs it. For example, a reply can join its
thread before Accomplice knows whether the account that wrote it belongs to a person or a bot.

## Returning content to a source

Keep the destination, audience and meaning the author chose. Use the destination's own formatting
where possible. When formatting has to change, keep the text readable. If Accomplice cannot
tell which account to mention, ask the author to choose. Never silently switch accounts or
broaden the audience.

The author chooses whether Accomplice or the source interprets an instruction. A leading slash
alone cannot make that choice. Translating a draft neither invokes a command nor sends a message.
Choosing Send can approve the exact action under the sending contract in `spec.md`
without a second confirmation.

## Limits

Access, deletion and fidelity (`lifecycle`) apply to every form of the message, including
derived text and saved images. Check access again when exporting. Rich embeds, full canvas
rendering, group identity and command invocation remain open questions.
