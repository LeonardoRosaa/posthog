# 01: Copy button on your messages

**What to build:** In the sandbox PostHog AI chat (both the Max chat in sandbox mode and the TaskTracker runner), each of your messages gets a copy button underneath it.
The button appears on hover and on keyboard focus and copies the message text.
It isn't behind the editing flag and ships on its own.
Editing (ticket 03) later adds its button next to this one.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A copy button sits under every user message in the sandbox thread, in both the lemon and quill skins
- [x] It appears on hover and on keyboard focus, and it is a real button, so it's reachable with Tab
- [x] Clicking it copies the message text and confirms the same way other copy actions in the app do
- [x] Not gated by a feature flag
- [x] LangGraph conversations are unchanged

## Resolution

Already shipped on `master` before this ticket was picked up: `6e6c261a7a9f` (#107452) added the copy button in the lemon skin, and `06966fa4ee68` (#109084) carried it into the quill skin. No code change was needed.

- Lemon: `HumanMessageFooter` in `products/posthog_ai/frontend/components/ThreadRow.tsx` (a `LemonButton`, toast on copy).
- Quill: `QuillHumanBubble` in `products/posthog_ai/frontend/components/quill/QuillMessages.tsx` (`QuillCopyButton`, icon turns into a check).
- Both use `data-attr="posthog-ai-human-message-copy"` and sit in a flex footer row next to the timestamp, so ticket 03's edit button goes beside it.

Checked in Storybook with headless Playwright (`ThreadView › MessageFooters` for lemon, `ThreadView/Quill › CompletedTurn` for quill): the button is a real `<button>`, hidden at rest, shown on hover and on Tab focus, and Enter puts the message text on the clipboard.
