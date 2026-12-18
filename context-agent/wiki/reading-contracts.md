# Reading and content contracts

The [content](../../context-human/concepts/content.md) and [reading](../../context-human/concepts/reading.md)
concepts, ADRs 017–025 and the conversation preferences in ADR-013 describe the approved
design. Check the code for implementation status.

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
