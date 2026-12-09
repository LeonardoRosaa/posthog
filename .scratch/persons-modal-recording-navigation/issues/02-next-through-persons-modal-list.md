# 02: Next through the persons modal list (tracer bullet)

**What to build:** The user clicks a data point on a trends insight, and the persons modal opens.
They click "View recording" next to a person, and the player modal opens on that recording.
They click the player's next button or press `N`, and the player moves to the next recording in the list without closing.

Next walks every recording of every loaded row, in list order.
Within a person it uses the order from ticket 01.
Rows without recordings are skipped.
Session rows (insights that list sessions instead of people) are part of the list, one recording each.

The modal header shows where the user is, for example "Recording 3 of 12 · Jane Doe".
For a session row, the name is the session's person when one is known.

Rules:

- When the user clicks "View recording", the persons modal hands the player modal a copy of the loaded list and the position of the clicked recording.
  The player modal covers the persons modal, so the list cannot change while the player is open.
- Each entry carries its session id, its matching events and the person's display name.
  The matching events still highlight in the player for each recording.
- Each recording starts from the beginning.
- Closing the player clears the list.
- Reloading the page or opening a shared `#sessionRecordingId=` link opens only that recording, with no position and no navigation.
- When the list has exactly one recording and every person is loaded, the player looks exactly as it does today.
- Other places that open the player modal (heatmaps, recording rows) pass no list and do not change.

The existing next button, the `N` shortcut and the 3-second auto-advance come from the player's `playNextRecording` prop.
Until ticket 05 lands, auto-advance runs even when the Replay autoplay toggle is off.
The ends of the list are handled in ticket 04.

**Blocked by:** 01

**Status:** done

- [x] Clicking "View recording" on any row opens the player on that recording, at the right position in the list
- [x] Next and `N` move across recordings of the same person, then on to the next person, in list order
- [x] Rows without recordings are skipped
- [x] Session rows are included
- [x] The header shows "Recording N of M" and the person's name, and updates on each move
- [x] Each recording starts at the beginning, with its own matching events highlighted
- [x] Closing the player clears the list; reopening from a different row starts a new list
- [x] A reload or shared link opens one recording with no navigation
- [x] A single recording with every person loaded looks the same as before
- [x] Opening the player from anywhere else looks and behaves the same as before
- [x] The player modal logic tests are extended: open with a list, next, close clears the list, open without a list

**Notes:** Every box is ticked for code written, but nothing was run, per the session rules: no tests, no typecheck, no browser. Ticket 08 must run `sessionPlayerModalLogic.test.ts` and `personsModalLogic.test.ts`, the typecheck and typegen check, and check the flow in a browser. The existing test `is set by openSessionPlayer and cleared by closeSessionPlayer` in `sessionPlayerModalLogic.test.ts` already expected `loadSessionRecordingsSuccess` and `selectedSessionRecording`, which the logic does not have, so it probably fails on master too. It was left as it was.

Names for later tickets:

- `sessionPlayerModalLogic` (`frontend/src/scenes/session-recordings/player/modal/`):
  - Types `SessionPlayerModalRecordingList` (`entries`, `position`, `hasMoreToLoad`) and `SessionPlayerModalRecordingListEntry` (`sessionRecording`, `personDisplayName: string | null`).
  - `openSessionPlayer(sessionRecording, initialTimestamp?, modalContext?, recordingList?)`: the list is the 4th argument. When `entries[position]` does not hold the opened recording, the list is dropped and the player opens without navigation.
  - Reducer `recordingList`, cleared by `closeSessionPlayer`.
  - Action `playNextRecordingInList`: reopens through `openSessionPlayer` at `position + 1` with `initialTimestamp` null. It does nothing at the last entry. Ticket 03 can add previous the same way.
  - Selectors `hasNextRecordingInList` and `showRecordingListPosition`. The second is true when the list has more than one entry or `hasMoreToLoad` is true.
- `SessionPlayerModal.tsx` passes `playNextRecording` only while `hasNextRecordingInList` is true, so at the last entry the next button is hidden, as in Replay. Ticket 04 changes this. The header shows `RecordingListPosition`, a private component at the bottom of the file, only while `showRecordingListPosition` is true. It is inside the existing `!isFullScreen` block, so it is already hidden in fullscreen (ticket 06).
- "Recording N of M" counts only loaded entries. When `hasMoreToLoad` is true, M is not the full total. Ticket 04 owns the copy for that case.
- `personsModalLogic`: selector `playerRecordingList` (`entries`, `firstPositionByActorId`) and selector `hasMoreActorsToLoad`. `PersonsModal.tsx` now uses `hasMoreActorsToLoad` for "Load more" and "More than". Group rows with recordings are in the list too, named with `groupDisplayId`.
- `ActorRow` takes an optional `recordingList` prop, positioned at the actor's first recording. The expanded "View recording i" buttons add `i`. `ViewRecordingButton` and `useRecordingButton` take an optional `recordingList` prop. They pass it only in modal mode.
- The three logics that connect `openSessionPlayer` have their generated type blocks updated by hand: `heatmapRecordingFallbackLogic`, `tracingViewerLogic` and `accountSessionReplaysLogic`.

