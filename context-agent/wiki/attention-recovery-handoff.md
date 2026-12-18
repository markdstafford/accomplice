# Done & muted recovery handoff (#146)

Repeating the active choice sends one undo for that choice. For example, if Mute replaced Done, pressing Mute again restores Done when eligible. Done then shows as pressed, not both controls cleared. No second undo is sent.

Use the committed filter to settle the recovery row. If the restored choice still matches the filter, the row stays and shows the restored choice. If it no longer matches, the row leaves. For example, restoring Done keeps a row in a view showing both choices, but removes it from a Mute-only view.

The reading concept edit (`context-human/concepts/reading.md#correcting-a-decision`) requires human approval. It should describe a single undo, the restored predecessor example, and staying on the conversation where it is still reachable.
