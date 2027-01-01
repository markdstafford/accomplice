---
created: 2026-12-17
last_updated: 2026-12-31
status: active
roadmap: conversation-reading
---

# Content

**Content** is what a person, app or agent wrote, including text Accomplice generates. This concept
defines what a message means as it moves between tools and readers. `sources` describes the records that
carry it, `conversations` explains which messages belong together, and `reading` describes how they
appear.

## One message, four forms

Priya writes "Ask @Alex in #rollout" in Slack and picks Alex and the channel from Slack's suggestions.
Later she pastes the same words into a code example. Only the first message refers to an account and a
place.

| Form | What it holds |
| --- | --- |
| Original | Slack's text, formatting, and evidence of the account and channel Priya picked. |
| Normalized | The words and the two references, in a form every tool shares. The code example stays literal. |
| Resolved | The names and links one reader may see. Curtis sees "Ask @Alex Chen in #rollout". Enzo can't see the channel, so he sees "Ask @Alex in #channel". |
| Assembled | Several messages in order, each with its author, place and time. A quoted conversation stays inside the message that quoted it. |

A reader's personal name for someone changes how a reference reads to that reader. It never changes what
the author wrote or whom they meant.

Generated titles, summaries and notes refer to accounts and places in the same way, and follow the same
rules about who sees what. Readers can tell which words Accomplice supplied.

## What a reference identifies

A reference points at the exact thing the author chose, and keeps pointing there when names or grouping
change.

- **A mention** identifies the account the author picked, even if the accounts grouped under that person
  change.
- **A place** stays the same place after a rename.
- **A link to a message, issue or pull request** keeps its original target, even if Accomplice groups the
  work into a different conversation.
- **A link to an Accomplice conversation or participant** opens the one the reader is allowed to see.
- **An ordinary link** keeps the author's destination and wording.
- **A broadcast** such as @here means the audience in that place at the time.

Only evidence from the source shows that someone was tagged. A link to a person's profile isn't a tag.
Reading or quoting a broadcast never notifies anyone.

### When a name is missing

A message appears as soon as it arrives, even if the source hasn't supplied every name. Until it does,
readers see an identifier they are allowed to see or a fallback such as "@someone". Groups and broadcasts
keep the source's wording until Accomplice knows more.

If a reader loses access, the label and link are removed at once. Another account's profile never stands
in for a missing one.

## What survives translation

Translation between tools keeps the meaning and structure of what was written:

- **Text and structure:** paragraphs, emphasis, quotes, lists, code and tables keep their meaning and
  order. A table value stays tied to its column, even where a table can't be drawn. A literal example of
  markup stays literal.
- **Tasks:** each keeps its checked state. A checkmark emoji isn't a task. Readers can't change it, and
  styling added for the reader never becomes part of the author's text.
- **Emoji:** a workspace's own emoji belongs to that workspace, because two workspaces can use one name
  for different pictures. The typed name appears when the picture can't.
- **Images and files:** images stay in place, with a description when they can't be shown. Other files
  keep a name and a permitted link to the source, or to the message that holds them.
- **Cards and previews:** a card that is a message's only content keeps its text or destination. A preview
  of a pasted link doesn't repeat the message, and isn't evidence about something the reader can't see.

## Searching and interpreting content

Searching for the words "Alex Chen" finds those words. Choosing the person Alex Chen finds references to
that person's accounts. A message can match one search and not the other.

Grouping and summaries use the normalized form, so one reader's personal names never change their result.
A name is never evidence of identity. That comes from `participants`.

Missing evidence holds up only the judgment that needs it. A reply joins its thread before Accomplice
knows whether a person or a bot wrote it.

## Returning content to a source

A draft keeps the destination, audience and meaning the author chose, in the destination's own formatting
where possible. If formatting has to change, the text stays readable. If Accomplice can't tell which
account to mention, it asks. It never switches accounts or widens the audience without asking.

The author chooses whether Accomplice or the source acts on an instruction. A leading slash isn't enough
to decide. Translating a draft never runs a command or sends a message. Choosing Send approves exactly
what the author reviewed, under the rules in `spec.md`, without a second confirmation.

## Limits

Access, deletion and fidelity (`lifecycle`) apply to every form of a message, including text derived from
it and saved images. Access is checked again on export.

Rich embeds, full canvases, the identity of groups and running commands are open questions.
