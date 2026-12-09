# 09: Edit analytics

**What to build:** Track how people use editing, so the team can decide on follow-ups such as keeping both versions or limiting edits to recent messages.
Events:
- **Edit started:** an editor opens
- **Edit saved:** a save succeeds
- **Edit cancelled:** an editor closes without saving

Each event carries:
- the number of messages removed
- whether those messages made project changes
- the edited message's position from the end of the conversation

The message text, original or edited, is never sent.

**Blocked by:** 08: Notice about project changes in the edit box

**Status:** ready-for-agent

- [ ] The three events fire once each at the right moment
- [ ] Each event carries the removed-message count, whether there were project changes, and the position from the end
- [ ] No event contains the original or edited text, or attached context
- [ ] Event and property names follow the repo's feature usage tracking guide
- [ ] Tests check that each event fires with its fields, and that no text is included
