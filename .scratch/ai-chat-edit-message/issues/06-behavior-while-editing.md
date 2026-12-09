# 06: Behavior while editing

**What to build:** Editing behaves predictably from start to finish:
- Only one message can be edited at a time.
  Starting an edit on another message is blocked while one is open.
- The main message box is paused while an edit is open and comes back on save or cancel.
- Shift+Enter adds a new line in the editor.
- If saving fails, including a 409 because the conversation changed under you, the thread stays as it was and your edited text stays in the editor with an error.

**Blocked by:** 03: Edit a message in a finished run

**Status:** ready-for-agent

- [ ] Only one editor can be open at a time
- [ ] The main message box is disabled while an editor is open and comes back on save or cancel
- [ ] Shift+Enter adds a new line, Enter saves and Escape cancels
- [ ] A failed save (network error, 403, 409) keeps the text and shows an error the user can act on
- [ ] Cancelling restores the original message
- [ ] Focus moves into the editor when it opens and back to the message when it closes
