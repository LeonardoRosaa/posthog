# 04: Disabled buttons at either end of the list

**What to build:** In the player opened from the persons modal, previous and next are always visible.
At either end of the list, the button that has nowhere to go is disabled, and its tooltip says why:

- On the first recording, previous says "This is the first recording".
- On the last loaded recording, when the persons modal has more people to load, next says "Load more people in the list to see more recordings".
- On the last recording, when every person is loaded, next says "This is the last recording".

`N` and `P` do nothing when their button is disabled.
When the last recording ends, auto-advance does not start.

In Replay and kiosk, the next button keeps today's behavior: it is hidden when there is no next recording.

Run `/writing-user-facing-copy` before finalizing the tooltip text.

**Blocked by:** 03

**Status:** done

- [x] Previous is disabled on the first recording, with the tooltip "This is the first recording"
- [x] Next is disabled on the last loaded recording, with the "Load more people" tooltip when more people can be loaded
- [x] Next is disabled on the last recording, with the tooltip "This is the last recording" when every person is loaded
- [x] `N` and `P` do nothing when their button is disabled
- [x] No auto-advance countdown starts at the end of the last recording
- [x] Replay and kiosk next buttons behave as before
- [x] The player modal logic tests cover both ends, and the "more people to load" case

**Notes:** Every box is ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no Storybook, no browser. Only oxfmt and oxlint ran on the changed files. Ticket 08 must run `sessionPlayerModalLogic.test.ts`, the typecheck and typegen check, and check in the browser: both ends, both tooltips for next, that `N` and `P` do nothing on a disabled button, that no countdown starts at the end of the last recording, and that Replay still hides next on its last recording.

- API: two optional player props, `playNextRecordingDisabledReason` and `playPreviousRecordingDisabledReason` (`string | null`) on `SessionRecordingPlayerLogicProps`, passed through `SessionRecordingPlayer.tsx`. They only matter when the matching callback (`playNextRecording` / `playPreviousRecording`) is not passed: then the button renders disabled with that reason as its `LemonButton` `disabledReason`, instead of rendering nothing. `PlayerController.tsx` reads them from `logicProps`; no new player selectors.
- `N`, `P` and the countdown needed no change: the modal still omits the callback at either end, and the hotkeys and the auto-advance effect already do nothing without it. Replay and kiosk pass no reason, so they render as before.
- The disabled next button leaves out the `SkipToNextButton` class, because that class only drives the countdown animation. It keeps `data-attr="recording-skip-to-next"` (and previous keeps `recording-skip-to-previous`). The disabled tooltip shows only the reason, not "Play the next recording" and the shortcut.
- `sessionPlayerModalLogic`: selectors `previousRecordingDisabledReason` and `nextRecordingDisabledReason` (`string | null`). Both are null when `showRecordingListPosition` is false, so a single recording with nothing to load still shows no buttons, as ticket 02 decided. `SessionPlayerModal.tsx` passes them to the player.
- Header copy, decided here: when `hasMoreToLoad` is true the header reads "Recording 3 of 12 loaded" instead of "Recording 3 of 12". "12+" or "of more than 12" would claim more recordings exist, but the people not loaded yet may have none. "loaded" is always true and matches the "Load more people" tooltip.
- Open for 08: the "Load more people…" tooltip says "people" even when the persons modal lists groups (group rows with recordings are in the list since ticket 02). The modal logic does not know the actor label. If 08 finds this matters, add the label to `SessionPlayerModalRecordingList` from `personsModalLogic`.
- Tests: a `test.each` in the `recording list` block covers first, middle, last with everything loaded, last loaded with more to load, and a single recording with and without more to load. The next test now also checks that next at the last entry does nothing, and the close and no-list cases check both reasons are null. No new story for the disabled state; 08 can add one if the visual check needs a baseline.
