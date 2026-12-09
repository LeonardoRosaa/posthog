# 03: Previous recording

**What to build:** In the player opened from the persons modal, the user clicks a previous button or presses `P`, and the player moves back to the previous recording in the list.
The header position and person name update the same way they do for next.

The player gains a `playPreviousRecording` prop, the counterpart of `playNextRecording`.
The previous button sits beside the existing next button in the player's control bar, so it stays visible in fullscreen.
Its tooltip shows the `P` shortcut, the same way the next button shows `N`.

Replay and kiosk do not pass the prop, so they show no previous button and do not bind `P`.

**Blocked by:** 02

**Status:** done

- [x] Previous and `P` move back one recording, across people, in list order
- [x] The previous button sits beside next in the control bar, with a tooltip that shows the `P` shortcut
- [x] `P` does nothing while focus is in a text input (the shared hotkey rules)
- [x] Without the prop, the player shows no previous button and `P` does nothing (Replay and kiosk unchanged)
- [x] The `PlayerController` story gets a `showPlayPrevious` toggle, next to the existing `showPlayNext`
- [x] The player modal logic tests cover previous

**Notes:** Every box is ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no Storybook, no browser. Only oxfmt and oxlint ran on the changed files. Ticket 08 must run `sessionPlayerModalLogic.test.ts`, the typecheck and typegen check, render the `Replay/Player/Controller` stories, and check previous and `P` in the browser.

- "`P` does nothing while focus is in a text input" comes from `useKeyboardHotkeys`, which ignores `input`, `textarea` and contenteditable targets. No test covers it; ticket 08 checks it in the browser.
- The previous button uses `IconSkipStart`, the mirror of next's `IconSkipEnd`. "Go to start" at the left of the same bar uses that icon too, so the bar shows the same glyph twice with different tooltips. There is no other skip-back icon in `@posthog/icons` or `lib/lemon-ui/icons`. Ticket 08 should look at it in the browser and decide whether a distinct icon is needed.
- Previous does not report an analytics event. Next reports `reportNextRecordingTriggered`; a previous event belongs to ticket 07.

Names for later tickets:

- `sessionRecordingPlayerLogic`: prop `playPreviousRecording?: () => void` (no `automatic` argument, because previous never runs on its own) and a selector `playPreviousRecording` that exposes it. `SessionRecordingPlayer.tsx` passes it through.
- `PlayerController.tsx`: private component `SkipToPrevious`, rendered just before `SkipToNext`. It binds `p` through `useKeyboardHotkeys`, renders nothing without the prop, and has `data-attr="recording-skip-to-previous"` and the tooltip "Play the previous recording" with `<KeyboardShortcut p />`.
- `sessionPlayerModalLogic`: action `playPreviousRecordingInList` (reopens through `openSessionPlayer` at `position - 1`, with `initialTimestamp` null; does nothing at the first entry) and selector `hasPreviousRecordingInList`.
- `SessionPlayerModal.tsx` passes `playPreviousRecording` only while `hasPreviousRecordingInList` is true, so on the first entry the previous button is hidden. Ticket 04 changes this to a disabled button.
- `PlayerController.stories.tsx`: `showPlayPrevious` arg and a new `WithPlayPreviousAndNext` story (adds visual baselines).
- Tests: a new case "moves back to the previous recording in the list…" walks 3 → 2 → 1 and checks that previous at the first entry does nothing; the close and no-list cases now also check `hasPreviousRecordingInList` and that previous does nothing without a list.
