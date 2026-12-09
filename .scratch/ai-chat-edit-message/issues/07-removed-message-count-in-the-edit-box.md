# 07: "N messages will be removed" in the edit box

**What to build:** Before saving, the edit box says how many messages will be removed.
A new read-only preview endpoint on the run takes the edited message's address and returns the number of messages after the cut.
The frontend calls it when editing starts.
The frontend can't count on its own, because it often loads only the tail of a long log.

Only user and assistant message bubbles count, matching what the user sees disappear.
Tool calls and markers such as "Conversation compacted" aren't counted.
The save endpoint runs the same check again.

**Blocked by:** 03: Edit a message in a finished run

**Status:** ready-for-agent

- [ ] The preview endpoint returns the removed-message count for an address, using the same ownership, flag and address checks as save
- [ ] The count includes every user and assistant message after the cut across the whole run history, and excludes tool calls and markers
- [ ] The edit box shows the count, with a loading state and no count if the preview fails
- [ ] Editing the last message shows that nothing will be removed, or no notice
- [ ] Backend tests cover a count across several runs
