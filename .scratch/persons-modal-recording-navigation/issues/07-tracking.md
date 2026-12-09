# 07: Tracking

**What to build:** The team can see whether people use navigation in the persons modal player, from the first click to the last recording watched.

- The existing `recording next recording triggered` event gains `source: 'persons_modal'` when it fires from the persons modal player.
  It keeps its `automatic` property.
  Replay and kiosk keep sending it without `source`.
- A new `recording previous recording triggered` event fires on previous, with `{ source }`.
- The "View recording" buttons in the persons modal get `data-attr="persons-modal-view-recording"`, so autocapture records where the flow starts.

Event names, property names and `data-attr` values are API, so do not change existing ones.

**Blocked by:** 03

**Status:** done

- [x] Next from the persons modal player sends `recording next recording triggered` with `source: 'persons_modal'` and the right `automatic` value
- [x] Previous from the persons modal player sends `recording previous recording triggered` with `source: 'persons_modal'`
- [x] Next in Replay and kiosk sends the event as before, without `source`
- [x] The persons modal "View recording" buttons carry `data-attr="persons-modal-view-recording"`
- [ ] Events checked locally (for example in the browser's network tab) as they fire

**Notes:** The first four boxes are ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no Storybook, no browser. Only oxfmt and oxlint ran on the changed files (oxlint shows only `no-cycle` warnings on imports that were there before). The last box is open for ticket 08.

How the player knows its source:

- `sessionRecordingEventUsageLogic`: new exported type `RecordingNavigationSource = 'persons_modal'`. `reportNextRecordingTriggered(automatic, source?)` captures `{ automatic }` plus `source` only when one is passed. New action `reportPreviousRecordingTriggered(source?)` captures `'recording previous recording triggered'` with `{ source }`. Typegen blocks updated by hand.
- `sessionRecordingPlayerLogic`: new optional prop `recordingNavigationSource?: RecordingNavigationSource`, and `reportPreviousRecordingTriggered` is connected beside `reportNextRecordingTriggered`. Connected typegen block updated by hand. `SessionRecordingPlayer.tsx` passes the prop through.
- `SessionPlayerModal.tsx` passes `recordingNavigationSource: 'persons_modal'` only while `recordingList` is set. The persons modal is the only opener that passes a list. If another opener passes one later, the source must move onto `SessionPlayerModalRecordingList`.
- `PlayerController.tsx`: `SkipToNext` reports `reportNextRecordingTriggered(automatic, logicProps.recordingNavigationSource)` from one helper used by the button, `N` and the auto-advance countdown. `SkipToPrevious` reports `reportPreviousRecordingTriggered(logicProps.recordingNavigationSource)` before it calls `playPreviousRecording`, from the button and `P`. Disabled buttons have no handler and report nothing.
- Replay and kiosk do not pass the prop, so next sends `{ automatic }` only. The previous event never fires there, because they pass no `playPreviousRecording`.
- `PersonsModal.tsx`: all three "View recording" buttons in `ActorRow` carry `data-attr="persons-modal-view-recording"`: the session-row button, the single-recording button, and the expanded "View recording i" buttons. The session-row one was not named in the ticket, but it opens the same player with the same list.
- Test: `sessionRecordingEventUsageLogic.test.ts`, one `it.each` with three rows (next with source, next without, previous with source) that checks the `posthog.capture` payload. The wiring from the modal through the player to the controller has no unit test; 08 checks it in the browser.

What ticket 08 must check in the browser (network tab, filter on `/e/` or `/i/v0/e/`, or `posthog.capture` in the console with debug on):

1. Persons modal, open a recording from a list of at least 3. Click next: `recording next recording triggered` with `automatic: false, source: 'persons_modal'`. Press `N`: the same.
2. Let a recording end with Replay autoplay on: the same event with `automatic: true, source: 'persons_modal'`.
3. Click previous and press `P`: `recording previous recording triggered` with `source: 'persons_modal'`.
4. Click a disabled next or previous button at a list end: no event.
5. Replay (playlist) next button, `N` and auto-advance: `recording next recording triggered` with `automatic` and no `source` key. Kiosk if it is reachable.
6. The persons modal "View recording" click shows in autocapture (`$autocapture`) with `data-attr="persons-modal-view-recording"`, for the single button and an expanded "View recording i" button.
7. Run `sessionRecordingEventUsageLogic.test.ts`, then once drop `source` from the next capture to see row 1 fail.
